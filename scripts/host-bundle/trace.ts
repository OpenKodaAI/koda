/**
 * What the headless Core loads: the files of `out/main` that its entries reach, and the packages
 * that those files import. Workers are entries of their own, since they are found by name.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
import { foreign } from './files.ts';
import type { Target } from './targets.ts';

/** Every entry of `electron.vite.config.ts` that the Core of a host starts. */
export const ENTRIES = [
  'core-cli',
  'artifact-preview',
  'audio-demux',
  'embedder-worker',
  'frame-worker',
  'ingest-worker',
  'koda-hook',
  'pty-host',
  'reader-entry',
  'speech-worker',
  'status-worker',
  'storage-recount',
  'upload-reconcile',
  'upload-worker',
] as const;

/**
 * The other entries: Electron's main process and what only the desktop starts. The pointer of a host
 * is moved by `koda-desk`, a program of its own (L23 §5.11).
 */
export const DESKTOP_ENTRIES = [
  'computer-driver',
  'core',
  'index',
  'legacy-settings',
  'screen-check',
  'smoke-modules',
] as const;

/** Loaded through `createRequire`, so no import names them. */
const REQUIRED = [
  '@img/sharp-wasm32',
  'fast-xml-parser',
  'gpt-tokenizer',
  'node-pty',
  'playwright-core',
  'sharp',
  'sqlite-vec',
  'turndown',
];
/** In the closure of a package, and never loaded by the Core: robots and browsers of a desktop. */
const LEFT_OUT = new Set(['robotjs', 'onnxruntime-web']);

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'`])([^"'`\n]+)\1/g;

function packageOf(name: string) {
  return name
    .split('/')
    .slice(0, name.startsWith('@') ? 2 : 1)
    .join('/');
}

export function trace(main: string, installed: (name: string) => boolean) {
  const files = new Set<string>();
  const packages = new Set(REQUIRED);
  const known: string[] = [...ENTRIES, ...DESKTOP_ENTRIES].map((entry) => entry + '.js').sort();
  const built = readdirSync(main).filter((name) => name.endsWith('.js'));
  if (built.sort().join() !== known.join())
    throw new Error('Say in trace.ts which entries a host needs. Built: ' + built.join(', '));
  const queue: string[] = ENTRIES.map((entry) => entry + '.js');
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    const text = readFileSync(join(main, file), 'utf8');
    for (const [, , name = ''] of text.matchAll(IMPORT)) {
      if (name.startsWith('.')) {
        // The names in the bundle have the same form on every computer that builds one.
        const next = posix.join(posix.dirname(file), name);
        if (existsSync(join(main, next))) queue.push(next);
      } else if (/^[@a-z]/.test(name) && installed(packageOf(name))) {
        packages.add(packageOf(name));
      }
    }
  }
  return { files: [...files].sort(), packages: [...packages].filter(installed).sort() };
}

interface Manifest {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

export interface Placed {
  /** `node_modules/a/node_modules/b` */
  at: string;
  from: string;
}

/**
 * The folder of a package as Node would find it from `from`. The slash asks for a package that has
 * the name of a module of Node, as `readable-stream` does with `string_decoder/`.
 */
export function locate(name: string, from: string): string | undefined {
  for (const folder of createRequire(join(from, 'x.js')).resolve.paths(name + '/') ?? []) {
    if (existsSync(join(folder, name, 'package.json'))) return realpathSync(join(folder, name));
  }
  return undefined;
}

function dependencies(from: string): string[] {
  const m = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8')) as Manifest;
  const peers = Object.keys(m.peerDependencies ?? {}).filter(
    (name) => m.peerDependenciesMeta?.[name]?.optional !== true,
  );
  return [
    ...new Set([
      ...Object.keys(m.dependencies ?? {}),
      ...Object.keys(m.optionalDependencies ?? {}),
      ...peers,
    ]),
  ].sort();
}

/**
 * Lays the packages out in one `node_modules`, without the links of pnpm. A second version of a
 * package goes under the one that needs it, where Node looks first.
 */
export function layOut(root: string, names: readonly string[], target: Target): Placed[] {
  const placed = new Map<string, string>();
  const queue: Placed[] = [];
  const add = (at: string, from: string) => {
    placed.set(at, from);
    queue.push({ at, from });
  };
  for (const name of names) {
    const from = locate(name, root);
    if (from !== undefined) add('node_modules/' + name, from);
  }
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const name of dependencies(next.from)) {
      const from =
        LEFT_OUT.has(name) || foreign(name, target) ? undefined : locate(name, next.from);
      if (from === undefined) continue;
      const own = next.at + '/node_modules/' + name;
      const seen = ancestors(next.at)
        .map((folder) => placed.get(folder + 'node_modules/' + name))
        .find((value) => value !== undefined);
      if (seen === undefined) add('node_modules/' + name, from);
      else if (seen !== from) add(own, from);
    }
  }
  return [...placed].map(([at, from]) => ({ at, from })).sort((a, b) => (a.at < b.at ? -1 : 1));
}

/** `node_modules/a/node_modules/b` → its own folder, that of `a`, and the root. */
function ancestors(at: string): string[] {
  const parts = at.split('/node_modules/');
  return [...parts.keys()]
    .reverse()
    .map((i) => parts.slice(0, i + 1).join('/node_modules/') + '/')
    .concat('');
}
