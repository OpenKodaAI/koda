/**
 * Which files of a package go to a host. A host gets what runs and the licences: no source, map,
 * type, test or binary of another system. `allowed` is the same rule for a finished archive.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { systemOf, type Target } from './targets.ts';

const LICENCE = /^(?:licen[cs]e|copying|notice|thirdparty[-_a-z]*|copyright|ofl)(?:[-._][^/]*)?$/i;
const RUNS = /(?:\.(?:js|cjs|mjs|json|node|wasm|dll|pfb|ttf|bcmap|icc|gz)|\.so(?:\.\d+)*|\.data)$/i;
/** `rg`, `apply-seccomp` and other programs that a package ships for one system. */
const PROGRAM = /(?:^|\/)(?:bin|vendor|prebuilds|build\/Release)\/(?:[^/]+\/)*[^/.]+(?:\.exe)?$/;
const TESTS =
  /(?:^|\/)(?:tests?|__tests__|__mocks__|spec|benchmarks?|examples?|coverage|\.github)\//i;
const SOURCES =
  /\.d\.[cm]?ts(?:\.map)?$|\.map$|(?:^|\/)(?:tsconfig[^/]*|\.package-lock|package-lock)\.json$/i;

/** Names of systems and processors in the paths of prebuilt binaries. */
const SYSTEMS = {
  darwin: ['darwin', 'macos'],
  win32: ['win32', 'windows', 'win'],
  linux: ['linux'],
} as const;
const PROCESSORS = { x64: ['x64', 'amd64'], arm64: ['arm64', 'aarch64'] } as const;
const NOWHERE = /^(?:freebsd|android|arm|armv7l?|ia32|x86|s390x|ppc64(?:le)?|riscv64|loong64)$/;

/** One word of a path that names another system. Zig, npm and prebuildify all part them this way. */
function names(word: string, target: Target): boolean {
  const system = systemOf(target);
  if (!system) return false;
  if (NOWHERE.test(word)) return true;
  if (/^(?:linux)?musl$/.test(word)) return !system.musl;
  if (word === 'gnu' || word === 'glibc') return system.musl;
  const other = (known: Record<string, readonly string[]>, own: string) =>
    Object.entries(known).some(([name, words]) => name !== own && words.includes(word));
  return other(SYSTEMS, system.platform) || other(PROCESSORS, system.arch);
}
const isForeign = (path: string, target: Target) =>
  path
    .toLowerCase()
    .split(/[/._-]/)
    .some((word) => names(word, target));
const NATIVE = /(?:\.(?:node|dll|exe|dylib)|\.so(?:\.\d+)*)$/i;
/** The package of the ONNX runtime has its library twice, and the module links to the short name. */
const TWICE = /(?:^|\/)libonnxruntime\.1\.\d[^/]*\.dylib$/;

/** A program without an ending in its name, which must keep the right to run. */
export const isProgram = (path: string) => PROGRAM.test(path) && !RUNS.test(path);

/** `path` is relative to the package, for example `dist/index.js`. */
export function wanted(path: string, name: string, target: Target): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (LICENCE.test(base)) return !TESTS.test(path);
  if (TESTS.test(path) || SOURCES.test(path) || TWICE.test(path)) return false;
  const native = NATIVE.test(path) || isProgram(path);
  if (!native) return RUNS.test(path);
  return target !== 'portable' && !isForeign(name + '/' + path, target);
}

/** A package of one system, for example `sqlite-vec-darwin-arm64`. */
const OF_ONE_SYSTEM = /(?:^@img\/sharp|^sqlite-vec|canvas|ripgrep)-(?!wasm32$)/;

/** A package for another system. No package of one system runs in `portable`. */
export const foreign = (name: string, target: Target) =>
  OF_ONE_SYSTEM.test(name) && (target === 'portable' || isForeign(name, target));

export function filesOf(folder: string, name: string, target: Target): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(folder.length + 1)
        .replaceAll('\\', '/'),
    )
    .filter((path) => !/(?:^|\/)node_modules\//.test(path) && wanted(path, name, target))
    .sort();
}
