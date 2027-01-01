import { lstat, mkdtemp, readdir, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { GitInventory } from './git-inventory';
import { missing, withVerified } from './scan';

/**
 * Only the passive options emitted by a plain init or clone can be taken outside confinement.
 * Includes, drivers, helpers, hooks and command-valued options could otherwise execute on
 * the next host-side Git operation. Unknown or ambiguous syntax goes to quarantine intact.
 */
const PASSIVE_KEYS: Record<string, ReadonlySet<string>> = {
  core: new Set([
    'repositoryformatversion',
    'filemode',
    'bare',
    'logallrefupdates',
    'ignorecase',
    'precomposeunicode',
    'symlinks',
    'protecthfs',
    'protectntfs',
    'autocrlf',
    'eol',
  ]),
  remote: new Set(['url', 'fetch', 'mirror', 'promisor', 'partialclonefilter', 'tagopt']),
  branch: new Set(['remote', 'merge', 'rebase']),
  extensions: new Set(['objectformat', 'refstorage', 'worktreeconfig']),
};

function passiveConfig(text: string) {
  let section = '';
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || /^[#;]/.test(value)) continue;
    if (/[\\\0\r\n]/.test(line)) return false;
    const header = /^\[(core|extensions|(?:branch|remote) "[^"\]]+")\]$/i.exec(value);
    if (header) {
      section = header[1]?.split(' ')[0]?.toLowerCase() ?? '';
      continue;
    }
    const field = /^([\w-]+)\s*=\s*(.+)$/.exec(value);
    const key = field?.[1]?.toLowerCase() ?? '';
    if (!PASSIVE_KEYS[section]?.has(key)) return false;
    if (key === 'url' && /^(?:[^/]*::|[-!|"])/.test(field?.[2] ?? '')) return false;
  }
  return true;
}

async function passive(path: string) {
  const stat = await lstat(path);
  const name = basename(path).toLowerCase();
  if (stat.isDirectory() && (name === 'hooks' || name === 'info')) {
    return withVerified(path, true, async (_fh, ref) => {
      const items = await readdir(ref, { withFileTypes: true });
      return items.every(
        (entry) =>
          entry.isFile() &&
          (name === 'hooks' ? entry.name.endsWith('.sample') : entry.name === 'exclude'),
      );
    });
  }
  if (name !== 'config' || !stat.isFile() || stat.nlink !== 1) return false;
  return withVerified(path, false, async (fh) => {
    // Larger configurations are preserved in quarantine too. Never load an unbounded file.
    const buffer = Buffer.alloc(256 * 1024);
    const { bytesRead } = await fh.read(buffer, 0, buffer.length, 0);
    return (
      bytesRead < buffer.length &&
      bytesRead === (await fh.stat()).size &&
      passiveConfig(buffer.toString('utf8', 0, bytesRead))
    );
  });
}

/** Move within the verified parent. No recursive deletion and no traversal of a new symlink. */
export async function isolateMetadata(path: string) {
  await withVerified(dirname(path), true, async (_fh, ref) => {
    await lstat(join(ref, basename(path)));
    const target = await mkdtemp(join(ref, '.koda-quarantine-'));
    await rename(join(ref, basename(path)), join(target, 'metadata'));
  });
}

export async function protectNewMetadata(
  before: ReadonlySet<string>,
  after: Pick<GitInventory, 'existing'>,
) {
  let count = 0;
  for (const path of after.existing) {
    if (before.has(path)) continue;
    try {
      if (await passive(path)) continue;
      await isolateMetadata(path);
      count++;
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  return count;
}
