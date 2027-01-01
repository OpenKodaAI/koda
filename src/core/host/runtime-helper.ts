import { createHash } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as z from 'zod';
import { KodaError, sameFileIdentity, workerEntry } from '../kernel';

declare const __KODA_DEVELOPMENT_NODE__: string | null;

export interface RuntimeHelperCommand {
  command: string;
  args: readonly string[];
}

interface Host {
  moduleUrl: string;
  electron: boolean;
  execPath: string;
  developmentNode: string | null;
  resourcesPath: unknown;
  platform: NodeJS.Platform;
  arch: string;
}

function localHost(): Host {
  return {
    moduleUrl: import.meta.url,
    electron: Boolean(process.versions['electron']),
    execPath: process.execPath,
    developmentNode:
      typeof __KODA_DEVELOPMENT_NODE__ === 'string' ? __KODA_DEVELOPMENT_NODE__ : null,
    resourcesPath: (process as { resourcesPath?: unknown }).resourcesPath,
    platform: process.platform,
    arch: process.arch,
  };
}

const unavailable = () => new KodaError('runtime.helper_unavailable');
const manifestLimit = 1_048_576;
const hashChunk = 65_536;
const pins = z.object({ hostHelpers: z.record(z.string(), z.unknown()) });
const pin = z.object({ size: z.int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const target = z.object({ kodaHook: pin });
const windowsTarget = z.object({ kodaWinsup: pin });

function checkedFile(file: string, access: number) {
  if (!isAbsolute(file) || relative(file, realpathSync.native(file)) !== '') throw unavailable();
  const stat = lstatSync(file);
  if (!stat.isFile() || !stat.size) throw unavailable();
  accessSync(file, access);
  return stat;
}

function readResource<T>(file: string, access: number, read: (fd: number, size: number) => T): T {
  const named = checkedFile(file, access);
  if (named.nlink !== 1) throw unavailable();
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFileIdentity(named, fstatSync(fd))) throw unavailable();
    const value = read(fd, named.size);
    if (!sameFileIdentity(named, checkedFile(file, access))) throw unavailable();
    return value;
  } finally {
    closeSync(fd);
  }
}

function manifest(fd: number, size: number) {
  if (size > manifestLimit) throw unavailable();
  const bytes = Buffer.alloc(size);
  if (readSync(fd, bytes) !== size) throw unavailable();
  return pins.parse(JSON.parse(bytes.toString('utf8')));
}

function verifyHelper(file: string, expected: z.infer<typeof pin>) {
  readResource(file, constants.R_OK | constants.X_OK, (fd, size) => {
    if (size !== expected.size) throw unavailable();
    const bytes = Buffer.alloc(Math.min(size, hashChunk));
    const hash = createHash('sha256');
    for (let remaining = size; remaining > 0;) {
      const count = readSync(fd, bytes, 0, Math.min(bytes.length, remaining), null);
      if (!count) throw unavailable();
      hash.update(bytes.subarray(0, count));
      remaining -= count;
    }
    if (hash.digest('hex') !== expected.sha256) throw unavailable();
  });
}

function packagedPins(host: Host): { root: string; pins: unknown } {
  if (typeof host.resourcesPath !== 'string' || !isAbsolute(host.resourcesPath))
    throw unavailable();
  const root = join(host.resourcesPath, 'resources');
  const { hostHelpers } = readResource(join(root, 'build-manifest.json'), constants.R_OK, manifest);
  return { root, pins: hostHelpers[`${host.platform}-${host.arch}`] };
}

function packaged(host: Host): RuntimeHelperCommand {
  const { root, pins } = packagedPins(host);
  const { kodaHook } = target.parse(pins);
  const command = join(root, 'helpers', host.platform === 'win32' ? 'koda-hook.exe' : 'koda-hook');
  verifyHelper(command, kodaHook);
  return { command, args: [] };
}

/** A missing interpreter or resource cannot be replaced by a command from the project. */
export function resolveRuntimeHelper(host: Host = localHost()): RuntimeHelperCommand | undefined {
  try {
    if (host.electron && host.developmentNode === null) return packaged(host);
    const command = host.electron ? host.developmentNode : host.execPath;
    if (!command || (host.electron && command === host.execPath)) return;
    checkedFile(command, constants.X_OK);
    const entry = workerEntry(host.moduleUrl, 'runtime-helper-entry.ts', 'koda-hook.js');
    const script = fileURLToPath(entry);
    if (basename(script) !== 'koda-hook.js') return;
    checkedFile(script, constants.R_OK);
    return { command, args: [script] };
  } catch {
    return;
  }
}

/**
 * `koda-winsup` on Windows, which starts each child of the Core in a Job Object (L01 §5.11). The app
 * has it among the helpers for hosts, and the bundle of a host beside its Node.
 */
export function resolveWinsup(host: Host = localHost()): string | undefined {
  if (host.platform !== 'win32') return;
  try {
    if (!host.electron) {
      const file = join(dirname(host.execPath), 'koda-winsup.exe');
      checkedFile(file, constants.X_OK);
      return file;
    }
    const { root, pins } = packagedPins(host);
    const file = join(root, 'host-helpers', `win32-${host.arch}`, 'koda-winsup.exe');
    verifyHelper(file, windowsTarget.parse(pins).kodaWinsup);
    return file;
  } catch {
    return;
  }
}
