import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { KodaError, defaultHeadlessDataDir, realFolder } from '../../kernel';
import { sha256Hex } from '../../workspace';
import type { Kernel } from './types';

type Profile = Pick<Kernel, 'config' | 'ports' | 'overrides'>;

function unavailable(): never {
  throw new KodaError('storage.dir_unavailable');
}

function platformBase(k: Profile) {
  const temp = k.overrides.storage?.osTmpDir ?? (__KODA_TEST_HOOKS__ ? tmpdir() : undefined);
  if (temp) return join(realpathSync.native(temp), 'koda-mcp');
  return mcpBase(k.ports.osUser.homeDir, k.ports.runtime.platform, process.env);
}

/** The folder of all MCP roots. Where the system keeps the data of apps may be behind a link. */
export function mcpBase(home: string | undefined, os: string, env: NodeJS.ProcessEnv): string {
  if (!home || !isAbsolute(home)) unavailable();
  const platform = os === 'darwin' || os === 'win32' ? os : 'linux';
  const parent = dirname(defaultHeadlessDataDir({ home, platform, env }));
  return join(realFolder(parent), platform === 'linux' ? 'koda-mcp' : 'Koda MCP');
}

function contains(parent: string, path: string) {
  const rel = relative(parent, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function checkParent(path: string) {
  if (!isAbsolute(path)) unavailable();
  let existing = path;
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = dirname(existing);
    if (existing === parent) unavailable();
    existing = parent;
  }
  if (
    !lstatSync(existing).isDirectory() ||
    relative(realpathSync.native(existing), existing) !== ''
  )
    unavailable();
}

function checkedPaths(k: Profile) {
  const data = realpathSync.native(k.config.dataDir);
  const root = join(platformBase(k), sha256Hex(Buffer.from(data)));
  if (contains(root, data) || contains(data, root)) unavailable();
  checkParent(root);
  const logs = join(data, 'logs', 'mcp');
  checkParent(logs);
  return { root, logs };
}

export function mcpStoragePaths(k: Profile) {
  try {
    return checkedPaths(k);
  } catch {
    return unavailable();
  }
}
