import { exactDropIdentity, type DropIdentity } from '@koda/contracts/host-bridge';
import { type BigIntStats, type Stats, chmodSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Data-directory layout (L02 §5.1). Only the entries M0 uses are listed. */
export interface DataDirLayout {
  root: string;
  db: string;
  lock: string;
  lockInfo: string;
  /** Present only while `koda-core serve --dev-attach` runs (L01 §2, §5.13). */
  devAttachToken: string;
  logs: string;
  crash: string;
  tmp: string;
  preMigrateBackups: string;
}

export function dataDirLayout(root: string): DataDirLayout {
  return {
    root,
    db: join(root, 'koda.db'),
    lock: join(root, 'koda.lock'),
    lockInfo: join(root, 'koda.lock.json'),
    devAttachToken: join(root, 'dev-attach.token'),
    logs: join(root, 'logs'),
    crash: join(root, 'crash'),
    tmp: join(root, 'tmp'),
    preMigrateBackups: join(root, 'backups', 'pre-migrate'),
  };
}

/**
 * The real name of a folder that the system or the user gives Koda: a home folder behind a link, or
 * the short name that Windows still has for a long one. Koda refuses links below the folders that
 * it makes itself, so what comes from outside gets its real name first. What does not exist yet
 * keeps its name.
 */
export function realFolder(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realFolder(parent), basename(path));
  }
}

/** Creates the directories M0 writes to, mode 0700 on POSIX (L02 §7). */
export function ensureDataDir(layout: DataDirLayout): void {
  for (const dir of [layout.root, layout.logs, layout.preMigrateBackups]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== 'win32') chmodSync(layout.root, 0o700);
}

export interface PlatformDirs {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}

/** Default data directory of the headless Core (L01 §5.13, L02 §5.1). */
export function defaultHeadlessDataDir({ platform, home, env }: PlatformDirs): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'koda-core');
  if (platform === 'win32') {
    return join(env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'koda-core');
  }
  return join(env['XDG_DATA_HOME'] || join(home, '.local', 'share'), 'koda-core');
}

type FileIdentity = Pick<Stats, 'dev' | 'ino' | 'mtimeMs' | 'size'>;
export function sameFileIdentity(left: FileIdentity, right: FileIdentity) {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

export function matchesDrop(expected: DropIdentity, stat: BigIntStats | Stats) {
  if ('mtimeNs' in expected) {
    if (!('mtimeNs' in stat)) return false;
    const exact = exactDropIdentity(stat);
    return (
      expected.ino === exact.ino &&
      expected.dev === exact.dev &&
      expected.size === exact.size &&
      expected.mtimeNs === exact.mtimeNs
    );
  }
  if ('mtimeNs' in stat || !Number.isSafeInteger(stat.ino) || !Number.isSafeInteger(stat.dev))
    return false;
  return sameFileIdentity(expected, stat);
}
