import { readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import * as z from 'zod';
import type { McpLaunch } from '@koda/contracts/entities/mcp';
import { KodaError } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';
import { invalid } from './review';

export type Package = Extract<McpLaunch, { kind: 'npm' | 'pypi' }>;
export interface Replay {
  lock: Buffer;
  lockHash: string;
  integrity: string;
}
export function failed(): never {
  throw new KodaError('mcp.install_failed');
}
const sri = z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/);
const npm = z.object({ version: z.string(), dist: z.object({ integrity: sri }) });
const python = z.object({ info: z.object({ version: z.string() }) });
const simple = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const exact = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const pyVersion = /^\d+(?:\.\d+)*(?:[a-z0-9.+!-]+)?$/i;
async function metadata(transport: ConnectionTransport, url: string, signal: AbortSignal) {
  const response = await transport.send(new Request(url, { signal, redirect: 'manual' }), {
    kind: 'registry',
  });
  if (!response.ok || !response.body) failed();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) failed();
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
export function checkName(pkg: Package) {
  const { kind, name, bin } = pkg;
  if (!(kind === 'npm' ? npmName : simple).test(name) || (bin && !simple.test(bin))) invalid();
  const selector = pkg.version ?? 'latest';
  const pattern = kind === 'npm' ? exact : pyVersion;
  if (selector !== 'latest' && !pattern.test(selector)) invalid();
  return { selector, pattern };
}
export async function pinPackage(
  pkg: Package,
  transport: ConnectionTransport,
  signal: AbortSignal,
  previous?: Replay,
) {
  const { name, kind } = pkg;
  const { selector, pattern } = checkName(pkg);
  if (previous) {
    if (!pattern.test(selector)) failed();
    return { launch: { ...pkg, version: selector }, integrity: previous.integrity };
  }
  if (kind === 'npm') {
    const remote = npm.parse(
      await metadata(
        transport,
        'https://registry.npmjs.org/' + encodeURIComponent(name) + '/' + selector,
        signal,
      ),
    );
    if (!exact.test(remote.version) || (selector !== 'latest' && selector !== remote.version))
      failed();
    return { launch: { ...pkg, version: remote.version }, integrity: remote.dist.integrity };
  }
  const version =
    selector === 'latest'
      ? python.parse(await metadata(transport, 'https://pypi.org/pypi/' + name + '/json', signal))
          .info.version
      : selector;
  if (!pyVersion.test(version)) failed();
  return { launch: { ...pkg, version }, integrity: '' };
}

const npmLock = z.object({
  packages: z.record(
    z.string(),
    z.object({
      version: z.string().optional(),
      resolved: z.string().optional(),
      integrity: z.string().optional(),
    }),
  ),
});
function normalizedName(name: string) {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}
function selectedWheel(pkg: Package, requirement: string) {
  const [name, version] = requirement.split('==');
  // uv normalizes PyPI version spellings. Count the selected distribution by its canonical name.
  return !!name && !!version && normalizedName(name) === normalizedName(pkg.name);
}
export function constrainWheel(pkg: Package, bytes: Buffer, expected: string) {
  if (!/^sha256:[0-9a-f]{64}$/.test(expected) || !pkg.version) failed();
  verifyLock(pkg, bytes, '');
  const selector = pkg.name + '==' + pkg.version;
  let count = 0;
  const lines = bytes
    .toString('utf8')
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((line) => {
      const fields = line.trim().split(/\s+/);
      const requirement = fields[0] ?? '';
      if (!selectedWheel(pkg, requirement) || requirement.split('==')[1] !== pkg.version)
        return line;
      if (!fields.includes('--hash=' + expected)) failed();
      count++;
      return selector + ' --hash=' + expected;
    });
  if (count !== 1) failed();
  return Buffer.from(lines.join('\n'));
}
export function verifyLock(pkg: Package, bytes: Buffer, integrity: string) {
  if (bytes.length > 16 * 1024 * 1024) failed();
  const text = bytes.toString('utf8');
  if (pkg.kind === 'pypi') {
    const deps = text
      .replace(/\\\r?\n/g, ' ')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    if (
      !deps.length ||
      deps.some(
        (s) => !s.includes('==') || !s.match(/--hash=sha256:[a-f0-9]{64}\b/) || s.startsWith('-'),
      )
    )
      failed();
    if (deps.filter((line) => selectedWheel(pkg, line.split(/\s+/, 1)[0] ?? '')).length !== 1)
      failed();
    return deps.length - 1;
  }
  const { packages } = npmLock.parse(JSON.parse(text));
  const top = packages['node_modules/' + pkg.name];
  if (!top || top.version !== pkg.version || top.integrity !== integrity) failed();
  for (const [name, item] of Object.entries(packages)) {
    if (!name) continue;
    if (!item.integrity || !item.resolved?.startsWith('https://registry.npmjs.org/')) failed();
  }
  return Object.keys(packages).filter(Boolean).length - 1;
}
export const binaryName = (pkg: Package) => pkg.bin ?? pkg.name.split('/').at(-1) ?? invalid();
export async function packageBin(pkg: Package, path: string) {
  let entry: string;
  const bin = binaryName(pkg);
  if (pkg.kind === 'npm') {
    const root = join(path, 'node_modules', pkg.name);
    const manifest = z
      .object({ bin: z.union([z.string(), z.record(z.string(), z.string())]) })
      .parse(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')));
    const script =
      typeof manifest.bin === 'string' ? manifest.bin : (manifest.bin[bin] ?? failed());
    entry = await realpath(join(root, script));
    if (!entry.startsWith(root + sep)) failed();
  } else
    entry = await realpath(
      join(path, '.venv', process.platform === 'win32' ? 'Scripts/' + bin + '.exe' : 'bin/' + bin),
    );
  if (!entry.startsWith(path + sep) || !(await stat(entry)).isFile()) failed();
  return entry;
}
