/**
 * Reads a finished bundle and names everything that must not be in it (L29 §5.6). It looks at the
 * archive and not at the folders it came from, so it also judges one that something else built.
 */
import { binaryOf, describe, newerThan } from '../package/binaries.ts';
import { NOTICES } from '../package/notices/index.ts';
import { readTarGz, readZip, type Listed } from './archive.ts';
import { wanted } from './files.ts';
import { isWindows, systemOf, type Target } from './targets.ts';

/** Debian 11 (L24b §5.29): what the oldest host has. */
const LIMITS = { GLIBC: [2, 31], GLIBCXX: [3, 4, 28], CXXABI: [1, 3, 12] } as const;
/** What a file of a bundle asks for and that system does not have. */
export const tooNew = (data: Buffer): string[] => newerThan(LIMITS, data);

/**
 * A function of `contracts/rpc` and the clock that tests move (R4472), which a release build drops.
 * The name of the flag stays in comments.
 */
const TEST_HOOKS = ['function contractWithTestHooks(', 'function steeredClock('] as const;

function belongs(path: string, target: Target): boolean {
  if (['LICENSE', 'app/package.json', 'app/resources/catalogue.json.gz'].includes(path))
    return true;
  if (needed(target).includes(path)) return true;
  if (/^lib\/[\w.-]+\.txt$/.test(path)) return systemOf(target)?.musl === true;
  if (/^app\/(?:chunks\/)?[\w-]+\.js$/.test(path)) return true;
  if (/^app\/resources\/(?:[\w-]+\/)*[\w.-]+\.(?:json|md)$/.test(path)) return true;
  const inside = /^app\/((?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/)+)(.+)$/.exec(path);
  if (!inside?.[1] || !inside[2]) return false;
  const name = inside[1].split('node_modules/').at(-1) ?? '';
  return wanted(inside[2], name.slice(0, -1), target);
}

/** What no bundle for this target can do without. */
export function needed(target: Target): string[] {
  const system = systemOf(target);
  const packages = 'app/node_modules/';
  if (!system)
    return [
      NOTICES,
      'bin/koda-core',
      'app/core-cli.js',
      packages + 'better-sqlite3/lib/binding.js',
      packages + 'better-sqlite3/lib/portable/database.mjs',
      packages + 'node-pty/lib/portable/pty.mjs',
    ];
  const { platform, arch, musl } = system;
  if (platform === 'linux')
    return [
      NOTICES,
      'bin/node',
      'bin/koda-core',
      'app/core-cli.js',
      packages + 'better-sqlite3/build/Release/better_sqlite3.node',
      packages + 'node-pty/build/Release/pty.node',
      `${packages}sqlite-vec-linux-${arch}/vec0.so`,
      ...(musl ? ['lib/libgcc_s.so.1', 'lib/libstdc++.so.6', 'lib/NOTICE.txt'] : []),
    ];
  const sqlite = `${packages}better-sqlite3/prebuilds/${target}.node`;
  const pty = `${packages}node-pty/prebuilds/${target}/`;
  if (platform === 'darwin')
    return [
      NOTICES,
      'bin/node',
      'bin/koda-core',
      'bin/koda-disclaim',
      'app/core-cli.js',
      sqlite,
      pty + 'pty.node',
      pty + 'spawn-helper',
      `${packages}sqlite-vec-${target}/vec0.dylib`,
    ];
  return [
    NOTICES,
    'bin/node.exe',
    'bin/koda-winsup.exe',
    'app/core-cli.js',
    sqlite,
    pty + 'conpty.node',
    // Nobody publishes this one for Windows on ARM. A Core without it searches by words only.
    ...(arch === 'x64' ? [packages + 'sqlite-vec-windows-x64/vec0.dll'] : []),
  ];
}

/** A program or library that the host cannot load, by what its header says. */
export function wrongBinary(data: Buffer, target: Target): string | undefined {
  const binary = binaryOf(data);
  if (!binary) return undefined;
  const system = systemOf(target);
  if (!system) return 'is for ' + describe(binary);
  // Every Windows runs 32-bit programs, and `ssh2` asks Pageant for a key through one.
  const old = system.platform === 'win32' && binary.archs[0] === 'x86' && !binary.library;
  const fits =
    binary.platform === system.platform &&
    (old || binary.archs.includes(system.arch)) &&
    (binary.libc === undefined || (binary.libc === 'musl') === system.musl);
  return fits ? undefined : 'is for ' + describe(binary);
}

export function problems(entries: readonly Listed[], target: Target, machine: string): string[] {
  const found: string[] = [];
  const paths = new Set(entries.map((entry) => entry.path));
  if (paths.size !== entries.length) found.push('a path is there twice');
  for (const path of needed(target)) if (!paths.has(path)) found.push('missing: ' + path);
  for (const { path, data, kind } of entries) {
    if (kind !== 'file') found.push('not a plain file: ' + path);
    if (path.startsWith('/') || path.split('/').some((part) => ['', '.', '..'].includes(part)))
      found.push('leads out of the folder: ' + path);
    else if (!belongs(path, target)) found.push('does not belong here: ' + path);
    if (
      /^app\/(?:chunks\/)?[\w-]+\.js$/.test(path) &&
      TEST_HOOKS.some((hook) => data.includes(hook))
    )
      found.push('has hooks of the test build: ' + path);
    if (data.includes(machine)) found.push('names a folder of the build machine: ' + path);
    const wrong = wrongBinary(data, target);
    if (wrong) found.push(`${wrong}: ${path}`);
    for (const version of tooNew(data)) found.push('asks for ' + version + ': ' + path);
  }
  return found.sort();
}

export const read = (archive: Buffer, target: Target) =>
  isWindows(target) ? readZip(archive) : readTarGz(archive);
