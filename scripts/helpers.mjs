/* global process, console -- a Node script; the lint config gives Node globals to TypeScript files only */
// Builds the C programs that Koda puts on a host (L29 §5.2) and records their size and SHA-256.
// usage: node scripts/helpers.mjs [<os>-<arch> …] [--sanitize] [--test]
// The x64 programs come from the compilers of the distribution, the arm64 ones from Zig (R5280), so
// one Linux computer builds them all. Those of macOS need the compiler of Apple.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { zigEnv, zigFolder } from './zig.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const sanitize = args.includes('--sanitize');
const here = `${process.platform}-${process.arch}`;

const STRICT = '-std=c11 -Wall -Wextra -Werror -pedantic -Wconversion -Wshadow -Wvla'.split(' ');
// No path and no date reaches the file, so one commit gives one hash.
const SAME = [`-ffile-prefix-map=${root}=.`];
const SAME_GNU = ['-Wl,--build-id=none', '-s'];
const HARD = ['-Os', '-fstack-protector-strong'];
const SANE = ['-O1', '-g', '-fno-omit-frame-pointer', '-fsanitize=address,undefined'];

const POSIX = ['common', 'posix'];
const WIN32 = ['common', 'win32'];

/** Node brings the header of its addons. An addon needs no version of Node or Electron of its own. */
const nodeHeaders = () => join(dirname(dirname(realpathSync(process.execPath))), 'include/node');

/** The compiler of Apple, on a Mac. The linker leaves the names of the source files out. */
const darwin = (arch) => ({
  compiler: () => ['clang'],
  flags: ['-arch', arch, '-mmacosx-version-min=12.0', '-Wl,-S,-x'],
  libraries: [],
  more: {
    'koda-desk': [
      ...['AppKit', 'ApplicationServices', 'Carbon'].flatMap((name) => ['-framework', name]),
      // macOS has it from 12.3 on, and the program asks for it from 14 on.
      ...['-weak_framework', 'ScreenCaptureKit'],
    ],
    'koda-keychain': [
      ...['CoreFoundation', 'Security'].flatMap((name) => ['-framework', name]),
      ...['-isystem', nodeHeaders(), '-bundle', '-undefined', 'dynamic_lookup'],
      // The newer calls keep their items only for an app with a profile of Apple.
      '-Wno-deprecated-declarations',
    ],
    'koda-guide': [
      ...['CoreFoundation', 'CoreGraphics'].flatMap((name) => ['-framework', name]),
      ...['-isystem', nodeHeaders(), '-bundle', '-undefined', 'dynamic_lookup'],
    ],
  },
  suffix: '',
  // Before the hash is taken: a manifest pins these bytes, and nobody signs them again (R5559).
  sign: (program, file) => codesign(file, `dev.koda.${program}`),
  programs: {
    'koda-hook': [...POSIX, 'hook', 'supervise'],
    'koda-disclaim': ['disclaim'],
    'koda-desk': [...POSIX, 'desk', 'desk/posix', 'desk/mac'],
  },
  // Main loads it. No host gets it, so it is not in the manifest, and the signature of the app covers it.
  addons: { 'koda-keychain': 'keychain', 'koda-guide': 'guide' },
  // A person gives the permissions of macOS to an app, so this one is no file of its own.
  apps: { 'koda-desk': { name: 'Koda Desk.app', id: 'dev.koda.desk', from: 'desk/mac' } },
});

/** Zig has a compiler for every system in one file. `target` is its name for the system. */
const zig = async (target) => [join(await zigFolder(), 'zig'), 'cc', '-target', target];

/** One static program serves glibc and musl hosts, so the C library is musl. */
const linux = (compiler, pie) => ({
  compiler,
  flags: ['-D_GNU_SOURCE', ...pie, '-Wl,-z,relro,-z,now,-z,noexecstack', ...SAME_GNU],
  libraries: [],
  suffix: '',
  programs: {
    'koda-hook': [...POSIX, 'hook', 'supervise'],
    'koda-netbridge': [...POSIX, 'netbridge'],
    'koda-desk': [...POSIX, 'desk', 'desk/posix', 'desk/x11'],
  },
});

const windows = (compiler, flags) => ({
  compiler,
  flags: [
    ...['-DUNICODE', '-D_UNICODE', '-municode', '-static'],
    '-Wl,--dynamicbase,--high-entropy-va,--nxcompat',
    ...flags,
    ...SAME_GNU,
  ],
  libraries: ['-lws2_32', '-lbcrypt'],
  // What only one program needs.
  more: {
    'koda-winsup': ['-lole32', '-loleaut32', '-lwbemuuid', '-liphlpapi', '-ladvapi32'],
    // Of the graphical kind, so that a scheduled task opens no console in front of the person.
    'koda-desk': [
      ...['-lgdi32', '-luser32', '-lshcore', '-lwtsapi32', '-ladvapi32'],
      '-Wl,--subsystem,windows',
    ],
    'desk-witness': ['-lgdi32', '-luser32', '-ladvapi32', '-Wl,--subsystem,windows'],
  },
  suffix: '.exe',
  programs: {
    'koda-hook': [...WIN32, 'hook'],
    'koda-git-credential': [...WIN32, 'git'],
    'koda-winsup': [...WIN32, 'winsup'],
    'koda-desk': [...WIN32, 'desk', 'desk/win32', 'winsup/pipe.c', 'winsup/request.c'],
  },
  // Only the tests start it, and it stays out of the manifest and of every package.
  tests: { 'desk-witness': '../test/helpers/witness.c' },
});

const TARGETS = {
  'linux-x64': linux(() => [sanitize ? 'gcc' : 'musl-gcc'], ['-static-pie', '-fPIE']),
  'linux-arm64': linux(() => zig('aarch64-linux-musl'), ['-static', '-pie', '-fPIE']),
  'win32-x64': windows(
    () => [process.platform === 'win32' ? 'gcc' : 'x86_64-w64-mingw32-gcc'],
    // An older linker leaves the first two of `windows` off, and it writes the time into the file.
    ['-D_WIN32_WINNT=0x0A00', '-DNTDDI_VERSION=0x0A000006', '-Wl,--no-insert-timestamp'],
  ),
  // The name says the oldest Windows, 10 with build 17763, as the two numbers above do.
  'win32-arm64': windows(() => zig('aarch64-windows.win10_rs5-gnu'), []),
  'darwin-arm64': darwin('arm64'),
  'darwin-x64': darwin('x86_64'),
};

/** Every source of a folder, or the one file that is named. */
const sources = (dir) =>
  dir.endsWith('.c')
    ? [join('helpers', dir)]
    : readdirSync(join(root, 'helpers', dir))
        .filter((name) => /\.[cm]$/.test(name))
        .sort()
        .map((name) => join('helpers', dir, name));

function tool(command, ...line) {
  const done = spawnSync(command, line, { cwd: root, stdio: 'inherit' });
  if (done.status === 0) return;
  console.error(`${command} failed`);
  process.exit(1);
}

/**
 * A signature is ad hoc unless `KODA_SIGN_IDENTITY` names a Developer ID of this computer (L29 §5.4).
 * With one, Apple wants the hardened runtime and a time stamp, or it does not notarise the app that
 * carries the program. A person then also keeps the permissions of `koda-desk` when it changes.
 */
function codesign(path, id) {
  const identity = process.env.KODA_SIGN_IDENTITY;
  const track = identity ? ['--options', 'runtime', '--timestamp'] : [];
  tool('codesign', '--force', '--sign', identity || '-', ...track, '--identifier', id, path);
  tool('codesign', '--verify', '--deep', '--strict', path);
}

/** Puts the program of an app into its folder, signs it and makes one file of it (L29 §5.2). */
async function bundle(program, { name, id, from }, out) {
  const { packApp, readApp } = await import('../src/core/hosts/install/app-file.ts');
  const app = join(out, 'app', name);
  const own = join(app, 'Contents/MacOS', program);
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  copyFileSync(join(root, 'helpers', from, 'Info.plist'), join(app, 'Contents/Info.plist'));
  renameSync(join(out, program), own);
  chmodSync(own, 0o755);
  chmodSync(join(app, 'Contents/Info.plist'), 0o644);
  codesign(app, id);
  const packed = packApp((await readApp(app)) ?? []);
  if (!packed) throw new Error(`${name} has a file that no app of Koda may have`);
  writeFileSync(join(out, program), packed);
}

async function build(name) {
  const target = TARGETS[name];
  if (!target) throw new Error(`no such target: ${name}`);
  const out = join(root, 'out', sanitize ? 'helpers-sanitize' : 'helpers', name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const manifest = {};
  const [compiler, ...first] = await target.compiler();
  const make = (program, code, file) => {
    const own = sanitize ? ['-D_GNU_SOURCE', ...SANE] : [...HARD, ...target.flags, ...SAME];
    if (code.some((source) => source.endsWith('.m'))) own.push('-fobjc-arc');
    const libraries = [...target.libraries, ...(target.more?.[program] ?? [])];
    const line = [...first, ...STRICT, ...own, ...code, ...libraries, '-o', file];
    const done = spawnSync(compiler, line, { cwd: root, stdio: 'inherit', env: zigEnv() });
    if (done.status === 0) return;
    console.error(`${compiler} did not build ${program} for ${name}`);
    process.exit(1);
  };
  for (const [program, dirs] of Object.entries(target.programs)) {
    const file = join(out, program + target.suffix);
    make(program, dirs.flatMap(sources), file);
    const app = target.apps?.[program];
    if (app) await bundle(program, app, out);
    else target.sign?.(program, file);
    const bytes = readFileSync(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    manifest[program] = { file: program + target.suffix, size: bytes.length, sha256 };
    console.warn(`${name} ${program} ${bytes.length} ${sha256}`);
  }
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const [addon, source] of Object.entries(target.addons ?? {})) {
    const file = join(out, `${addon}.node`);
    make(addon, sources(source), file);
    target.sign?.(addon, file);
  }
  for (const [program, source] of Object.entries(target.tests ?? {})) {
    mkdirSync(join(out, 'test'), { recursive: true });
    make(program, sources(source), join(out, 'test', program + target.suffix));
  }
}

const named = args.filter((arg) => !arg.startsWith('--'));
for (const name of named.length ? named : [here]) await build(name);
if (args.includes('--test')) {
  const vitest = join(root, 'node_modules/vitest/vitest.mjs');
  const env = { ...process.env, ...(sanitize ? { KODA_HELPERS_DIR: 'out/helpers-sanitize' } : {}) };
  const run = spawnSync(process.execPath, [vitest, 'run', '--project', 'helpers'], {
    cwd: root,
    stdio: 'inherit',
    env,
  });
  process.exitCode = run.status ?? 1;
}
