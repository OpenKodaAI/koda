/**
 * The packages of the Core as they are on the host's system. pnpm chooses the binaries of a package
 * by system, processor and C library, so for another system the same lockfile is installed a second
 * time in `out/host/modules/<target>`, without running any script of a package.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { out, root, sha256 } from './pins.ts';
import { systemOf, type Target } from './targets.ts';

const isGlibc = () =>
  (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header
    ?.glibcVersionRuntime !== undefined;

/** The folder whose `node_modules` has the packages for `target`. */
export function packagesFor(target: Target): string {
  const system = systemOf(target);
  // `portable` has no binaries at all, so any set of packages will do.
  if (!system) return root;
  const own = system.platform === process.platform && system.arch === process.arch;
  if (own && (system.platform !== 'linux' || system.musl !== isGlibc())) return root;
  const folder = join(out, 'modules', target);
  const files = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];
  const key = sha256(files.map((file) => readFileSync(join(root, file), 'utf8')).join('\n'));
  const kept = join(folder, 'key');
  if (existsSync(kept) && readFileSync(kept, 'utf8') === key) return folder;
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const file of files) cpSync(join(root, file), join(folder, file));
  // The lockfile names each patch with its hash, also those of packages that no host gets.
  cpSync(join(root, 'patches'), join(folder, 'patches'), { recursive: true });
  for (const name of readdirSync(join(root, 'packages'))) {
    mkdirSync(join(folder, 'packages', name), { recursive: true });
    cpSync(
      join(root, 'packages', name, 'package.json'),
      join(folder, 'packages', name, 'package.json'),
    );
  }
  const args = ['install', '--frozen-lockfile', '--ignore-scripts', '--prod', '--filter', '.'];
  args.push('--os', system.platform, '--cpu', system.arch);
  if (system.platform === 'linux') args.push('--libc', system.musl ? 'musl' : 'glibc');
  const done = spawnSync('pnpm', args, {
    cwd: folder,
    stdio: ['ignore', 'inherit', 'inherit'],
    shell: process.platform === 'win32',
  });
  if (done.status !== 0) throw new Error('pnpm did not install the packages for ' + target);
  writeFileSync(kept, key);
  return folder;
}
