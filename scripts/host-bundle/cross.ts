/**
 * The native modules for Linux on ARM and for musl (R5283). Zig compiles them on one Linux machine
 * and links its own C++ library into them, so they ask a host for nothing but its C library.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zigEnv, zigFolder } from '../zig.mjs';
import { readTarGz, type Entry } from './archive.ts';
import { pinned, pinsIn, sha256 } from './pins.ts';
import { systemOf, type Target } from './targets.ts';
import { locate } from './trace.ts';

/** Only what Node looks for is visible, so the C++ library of a module never meets that of Node. */
const EXPORTS = '{ global: napi_*; node_api_*; sqlite3_vec_*; local: *; };\n';
const SHARED = ['-shared', '-fPIC', '-s', '-w', '-DNDEBUG', '-Wl,-Bsymbolic'];

/** The options of SQLite that better-sqlite3 builds with, from its own `defines.gypi`. */
export function sqliteDefines(gypi: string): string[] {
  const found = [...gypi.matchAll(/^\s*'([A-Z][A-Z0-9_]*(?:=-?\d+)?)',?$/gm)];
  if (found.length < 20) throw new Error('better-sqlite3 lists its options in another way');
  return found.map(([, define = '']) => '-D' + define);
}

/** `headers` is the unpacked release of Node. */
export async function crossCompile(
  packages: string,
  headers: string,
  work: string,
  target: Target,
): Promise<Entry[]> {
  const system = systemOf(target);
  if (system?.platform !== 'linux') throw new Error('Zig builds no modules for ' + target);
  const sqlite = folderOf('better-sqlite3', packages);
  const pty = folderOf('node-pty', packages);
  const vector = `sqlite-vec-linux-${system.arch}`;
  const made: [path: string, file: string][] = [
    ['better-sqlite3/build/Release/better_sqlite3.node', 'better_sqlite3.node'],
    ['node-pty/build/Release/pty.node', 'pty.node'],
    // The one on npm asks for functions of glibc. On ARM with glibc it is the right one.
    ...(system.musl ? [[`${vector}/vec0.so`, 'vec0.so'] satisfies [string, string]] : []),
  ];
  const answer = () =>
    made.map(([path, file]) => ({
      path: 'app/node_modules/' + path,
      data: readFileSync(join(work, file)),
      executable: false,
    }));
  const key = keyOf([target, join(sqlite, 'package.json'), join(pty, 'package.json')]);
  const kept = join(work, 'key');
  if (existsSync(kept) && readFileSync(kept, 'utf8') === key) return answer();
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const zig = join(await zigFolder(), 'zig');
  const triple = `${system.arch === 'arm64' ? 'aarch64' : 'x86_64'}-linux-${system.musl ? 'musl' : 'gnu.2.31'}`;
  // Every source is copied first, so no path of this computer can get into a file.
  const compile = (language: 'cc' | 'c++', ...args: string[]) => {
    const done = spawnSync(zig, [language, '-target', triple, ...args], {
      cwd: work,
      env: zigEnv(),
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    if (done.status !== 0) throw new Error(`Zig did not build ${args.at(-1) ?? ''} for ${target}`);
  };
  const copy = (from: string, to: string) => cpSync(from, join(work, to), { recursive: true });
  writeFileSync(join(work, 'exports.map'), EXPORTS);
  copy(join(headers, 'include/node'), 'node');
  copy(join(sqlite, 'src'), 'sqlite/src');
  copy(join(sqlite, 'deps/sqlite3'), 'sqlite/deps');
  copy(folderOf('node-addon-api', sqlite), 'sqlite/api');
  copy(join(pty, 'src/unix'), 'pty/src');
  copy(folderOf('node-addon-api', pty), 'pty/api');
  const shared = [...SHARED, '-Wl,--version-script=exports.map', '-Inode'];
  const options = sqliteDefines(readFileSync(join(sqlite, 'deps/defines.gypi'), 'utf8'));
  compile(
    'cc',
    ...['-O3', '-fPIC', '-std=c99', '-w', '-DNDEBUG', ...options],
    ...['-c', 'sqlite/deps/sqlite3.c', '-o', 'sqlite3.o'],
  );
  compile(
    'c++',
    ...shared,
    ...['-O3', '-std=c++20', '-fvisibility=hidden', '-DNODE_GYP_MODULE_NAME=better_sqlite3'],
    ...['-DNAPI_VERSION=10', '-DNAPI_DISABLE_CPP_EXCEPTIONS'],
    ...['-DNODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS', '-DBUILDING_NODE_EXTENSION'],
    ...['-Isqlite/api', '-Isqlite/deps', 'sqlite/src/better_sqlite3.cpp', 'sqlite3.o'],
    ...['-o', 'better_sqlite3.node'],
  );
  compile(
    'c++',
    ...shared,
    ...['-O2', '-fexceptions', '-fvisibility=hidden', '-DNODE_GYP_MODULE_NAME=pty'],
    ...['-DNAPI_CPP_EXCEPTIONS', '-DBUILDING_NODE_EXTENSION', '-Ipty/api', 'pty/src/pty.cc'],
    ...['-o', 'pty.node'],
  );
  if (system.musl) {
    for (const { path, data } of readTarGz(await sourceOf('sqlite-vec')))
      if (/^sqlite-vec\.[ch]$/.test(path)) writeFileSync(join(work, path), data);
    // The file takes its number types from here, and musl does not bring them along.
    const types = ['-D_GNU_SOURCE', '-include', 'sys/types.h'];
    const neon = system.arch === 'arm64' ? ['-DSQLITE_VEC_ENABLE_NEON'] : [];
    compile(
      'cc',
      ...shared,
      '-O3',
      ...types,
      ...neon,
      '-Isqlite/deps',
      'sqlite-vec.c',
      '-o',
      'vec0.so',
    );
  }
  writeFileSync(kept, key);
  return answer();
}

export function sourceOf(name: string): Promise<Buffer> {
  const pin = pinsIn('sources.json')[name];
  if (!pin) throw new Error(name + ' has no pin in sources.json');
  return pinned(pin);
}

function folderOf(name: string, from: string): string {
  const folder = locate(name, from);
  if (folder === undefined) throw new Error(name + ' is not installed');
  return folder;
}

/** Everything that decides the result: files by their content, other words as they are. */
export function keyOf(parts: readonly string[]): string {
  const here = ['cross.ts', 'node.json', 'sources.json', '../zig.json'];
  const files = here.map((file) => join(import.meta.dirname, file));
  return sha256(
    [...files, ...parts].map((part) => (existsSync(part) ? readFileSync(part) : part)).join('\n'),
  );
}
