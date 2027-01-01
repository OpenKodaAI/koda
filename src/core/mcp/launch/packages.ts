import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { McpLaunch } from '@koda/contracts/entities/mcp';
import type { ConnectionTransport } from '../../provider-net';
import { KodaError } from '../../kernel';
import { sha256Hex } from '../../workspace';
import { type CommandDeps, childEnv, npmCli, runHelper } from './commands';
import {
  type Package,
  type Replay,
  failed,
  packageBin,
  pinPackage,
  constrainWheel,
  verifyLock,
} from './package-pin';
import { executable, invalid } from './review';
import type { RuntimeManager } from './runtime';

interface PackageDeps extends CommandDeps {
  catalogueIntegrity?: string | undefined;
  transport: ConnectionTransport;
  runtime: Pick<RuntimeManager, 'acquire'>;
}
type Runner = (args: string[]) => Promise<string>;
/** What npm is told in the folder of one server, on this computer and on a host. */
export function npmArguments(
  folder: string,
  below: (folder: string, name: string) => string,
  selector: string,
  { replay, scripts }: { replay: boolean; scripts: boolean },
) {
  const split = selector.lastIndexOf('@');
  return {
    manifest: JSON.stringify({
      private: true,
      dependencies: { [selector.slice(0, split)]: selector.slice(split + 1) },
    }),
    args: [
      replay ? 'ci' : 'install',
      '--prefix',
      folder,
      '--userconfig',
      below(folder, 'user.npmrc'),
      '--globalconfig',
      below(folder, 'global.npmrc'),
      '--cache',
      below(folder, 'cache'),
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--fetch-retries=0',
      '--save-exact',
      '--registry=https://registry.npmjs.org/',
      ...(!scripts || !replay ? ['--ignore-scripts'] : []),
      ...(replay ? [] : [selector]),
    ],
  };
}
/** The steps of uv there: the lock, the environment and the wheels with their hashes. */
export function wheelArguments({ replay, scripts }: { replay: boolean; scripts: boolean }) {
  const binary = scripts && replay ? [] : ['--only-binary', ':all:'];
  const files = ['requirements.in', '-o', 'requirements.txt', '--no-config'];
  return {
    compile: ['pip', 'compile', '--generate-hashes', ...binary, ...files],
    venv: ['venv', '.venv', '--no-config'],
    install: ['pip', 'install', '--require-hashes', ...binary, '-r', ...files.slice(2)],
  };
}
async function npmInstall(
  path: string,
  node: string,
  selector: string,
  run: Runner,
  previous?: Replay,
  scripts = false,
) {
  const lock = join(path, 'package-lock.json');
  const { manifest, args } = npmArguments(path, join, selector, { replay: !!previous, scripts });
  await writeFile(join(path, 'package.json'), manifest);
  if (previous) await writeFile(lock, previous.lock);
  await run([npmCli(node), ...args]);
  return readFile(lock);
}
async function wheelInstall(
  path: string,
  pkg: Package,
  run: Runner,
  previous?: Replay,
  scripts = false,
  expected?: string,
) {
  const file = join(path, 'requirements.txt');
  const steps = wheelArguments({ replay: !!previous, scripts });
  if (previous) await writeFile(file, previous.lock);
  else {
    await writeFile(join(path, 'requirements.in'), pkg.name + '==' + pkg.version + '\n');
    await run(steps.compile);
  }
  let bytes = await readFile(file);
  if (expected) {
    bytes = constrainWheel(pkg, bytes, expected);
    await writeFile(file, bytes);
  }
  verifyLock(pkg, bytes, '');
  await run(steps.venv);
  await run(steps.install);
  return bytes;
}
export async function installPackage(
  d: PackageDeps,
  pkg: Package,
  id: string,
  signal: AbortSignal,
  scripts: boolean,
  previous?: Replay,
) {
  if (previous && sha256Hex(previous.lock) !== previous.lockHash) failed();
  const runtime = await d.runtime.acquire(pkg.kind === 'npm' ? 'node' : 'uv');
  let path: string | undefined;
  try {
    const { launch, integrity } = await pinPackage(pkg, d.transport, signal, previous);
    if (launch.kind === 'npm' && d.catalogueIntegrity && d.catalogueIntegrity !== integrity)
      failed();
    if (previous) verifyLock(launch, previous.lock, integrity);
    const root = join(d.root, 'pkgs', launch.kind, launch.name + '@' + launch.version);
    await mkdir(root, { recursive: true, mode: 0o700 });
    path = await mkdtemp(join(root, id + '-'));
    const cwd = path;
    const env = childEnv(d, cwd, {}, dirname(runtime.command));
    env.HOME = cwd;
    if (process.platform === 'win32') env.USERPROFILE = cwd;
    if (pkg.kind === 'pypi') {
      env.UV_PYTHON_INSTALL_DIR = join(d.root, 'runtime', 'python');
      env.UV_CACHE_DIR = join(d.root, 'cache', 'uv');
    }
    const run: Runner = (args) => runHelper(d, runtime.command, args, cwd, signal, env);
    const lock =
      launch.kind === 'npm'
        ? await npmInstall(
            path,
            runtime.command,
            launch.name + '@' + launch.version,
            run,
            previous,
            scripts,
          )
        : await wheelInstall(path, launch, run, previous, scripts, d.catalogueIntegrity);
    const lockedDependencies = verifyLock(launch, lock, integrity);
    const lockHash = sha256Hex(lock);
    if (previous && previous.lockHash !== lockHash) failed();
    return {
      launch,
      integrity: integrity || lockHash,
      lockedDependencies,
      lock,
      lockHash,
      path,
      bin: await packageBin(launch, path),
    };
  } catch (e) {
    if (path) await rm(path, { recursive: true, force: true });
    if (e instanceof KodaError) throw e;
    return failed();
  } finally {
    await runtime.release();
  }
}

type Image = Extract<McpLaunch, { kind: 'oci' }>;
export async function engine(d: CommandDeps) {
  const path = d.env.PATH ?? '';
  const command = (await executable('docker', path)) ?? (await executable('podman', path));
  if (!command || /\.(cmd|bat)$/i.test(command))
    throw new KodaError('mcp.runtime_missing', { params: { tool: 'docker' } });
  return command;
}
export async function resolveImage(d: CommandDeps, image: Image, signal: AbortSignal) {
  const reference = imageReference(image);
  const command = await engine(d);
  await mkdir(d.root, { mode: 0o700, recursive: true });
  return pullImage(image, reference, (args) => runHelper(d, command, args, d.root, signal));
}
export function imageReference({ name, digest, version = 'latest' }: Image) {
  if (
    !/^[a-z0-9][a-z0-9._:-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/.test(name) ||
    !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(version)
  )
    invalid();
  return name + (digest ? '@' + digest : ':' + version);
}
export async function pullImage(image: Image, reference: string, run: Runner) {
  await run(['pull', reference]);
  const text = await run(['image', 'inspect', '--format', '{{index .RepoDigests 0}}', reference]);
  const exact = /@(sha256:[0-9a-f]{64})$/.exec(text)?.[1];
  if (!exact || (image.digest && image.digest !== exact)) failed();
  return { ...image, digest: exact, version: exact };
}
export function containerInvocation(
  image: Image,
  keys: string[],
  hosts: string[],
  args: string[],
  data: string,
) {
  if (!image.digest || data.includes(',')) invalid();
  return [
    'run',
    '--rm',
    '-i',
    '--read-only',
    '--mount',
    'type=bind,src=' + data + ',dst=/data',
    '--network',
    hosts.length ? 'bridge' : 'none',
    ...keys.flatMap((key) => ['-e', key]),
    image.name + '@' + image.digest,
    ...args,
  ];
}
